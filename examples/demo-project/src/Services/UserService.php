<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\User;

class UserService
{
    public function register(User $user): void
    {
        // Попробуйте autocomplete: $user-> (методы User) и User:: (статические).
        $user->getName();
        User::find(1);
    }

    public function createFresh(): User
    {
        // Здесь тоже работает встроенный fallback-autocomplete.
        $fresh = new User('demo', 'demo@example.com');
        $fresh->save();

        return $fresh;
    }
}
